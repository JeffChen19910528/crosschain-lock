// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title ReleaseBridge
 * @dev Chain B 側：Oracle 呼叫後釋放等額資產給接收者
 *      透過 processedRequests mapping 防止重複釋放（序列化保護）
 */
contract ReleaseBridge {
    address public oracle;
    mapping(bytes32 => bool) public processedRequests;

    event CrossChainReleased(
        bytes32 indexed requestId,
        address indexed recipient,
        uint256 amount,
        uint256 nonce
    );

    modifier onlyOracle() {
        require(msg.sender == oracle, "Not oracle");
        _;
    }

    constructor(address _oracle) {
        oracle = _oracle;
    }

    /**
     * @dev Oracle 呼叫此函數完成跨鏈釋放
     */
    function release(
        bytes32 requestId,
        address payable recipient,
        uint256 amount,
        uint256 nonce
    ) external onlyOracle {
        require(!processedRequests[requestId], "Already processed");
        require(address(this).balance >= amount, "Insufficient bridge funds");

        processedRequests[requestId] = true;

        recipient.transfer(amount);

        emit CrossChainReleased(requestId, recipient, amount, nonce);
    }

    function deposit() external payable {}

    function getBalance() external view returns (uint256) {
        return address(this).balance;
    }

    receive() external payable {}
}
